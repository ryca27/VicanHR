import { Component, inject, OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ReactiveFormsModule } from '@angular/forms';

@Component({
  selector: 'app-home',
  imports: [RouterLink, ReactiveFormsModule],
  templateUrl: './home.html',
  styleUrl: './home.scss',
})
export class Home implements OnInit {
  private router = inject(Router);


  genderOptions = [
    {label: "Boy", value: "Boy"},
    {label: "Girl", value: "Girl"},
    {label: "Bakla", value: "Bakla"},
    {label: "Tomboy", value: "Tomboy"},
  ]

  tableColumns = ['Full Name', 'Age','Gender', 'Utotin']
  tableRows = [
     {
      'name':'Ryan',
      'age': 33,
      'gender': 'Male',
      'utotin': 'No'
    },
    {
      'name':'Lea',
      'age': 32,
      'gender': 'Female',
      'utotin': 'No'
    }
  ]

  ngOnInit(){
  }

  navigate(path: string): void{
    this.router.navigateByUrl(`/${path}`);
  }
}
